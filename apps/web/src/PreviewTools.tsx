import { useEffect, useMemo, useRef, useState } from 'react'
import { desktop } from './desktop'
import { ChevronDown, Image, Palette, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { IconButton, Row, Switch } from './controls'
import { duration, fmt } from './project'
import { pathColors } from './geometry/toolpaths'
import {
  breakdown,
  colorModes,
  featureNames,
  moveValue,
  ramp,
  unavailable,
  valueRange,
  type ColorMode,
} from './geometry/insights'
import type { SliceResult } from './engine'
import { sizeLabel, thumbnailChoices } from './io/thumbnails'
import './preview.css'

export type Insights = ReturnType<typeof usePreviewInsights>

/** Color mode, its range and the move scrubber for the preview on screen. */
export function usePreviewInsights(show: SliceResult | undefined, layer: number, paths: boolean[]) {
  const [mode, setMode] = useState<ColorMode>('feature')
  const [scrub, setScrub] = useState<{ result: SliceResult; layer: number; moves: number }>()
  const [playing, setPlaying] = useState(false)
  const current = show?.layers[layer - 1]
  const count = current ? current.segments.length / 5 : 0
  // A new layer or result starts with the whole layer drawn.
  const moves = scrub && scrub.result === show && scrub.layer === layer ? scrub.moves : undefined
  const reason = show && mode !== 'feature' ? unavailable(show, mode) : undefined
  const active: ColorMode = show && !reason ? mode : 'feature'
  const range = useMemo(
    () => (show && active !== 'feature' ? valueRange(show, active, paths) : undefined),
    [show, active, paths],
  )
  const color = useMemo(
    () => (range ? { mode: active, low: range.min, high: range.max } : undefined),
    [active, range],
  )
  const seek = (next: number | undefined) => {
    if (!show) return
    if (next === undefined || next >= count) {
      setScrub(undefined)
      setPlaying(false)
    } else setScrub({ result: show, layer, moves: Math.max(1, Math.round(next)) })
  }
  const step = (delta: number) => {
    setPlaying(false)
    seek((moves ?? count) + delta)
  }
  // Play a layer in about eight seconds, however many moves it has.
  useEffect(() => {
    if (!playing) return
    const id = setTimeout(() => {
      if (moves === undefined) setPlaying(false)
      else seek(moves + Math.max(1, Math.ceil(count / 480)))
    }, 16)
    return () => clearTimeout(id)
  })
  return {
    mode,
    setMode,
    reason,
    active,
    range,
    color,
    moves,
    count,
    seek,
    step,
    playing,
    play: () => {
      if (playing) return setPlaying(false)
      if (moves === undefined) seek(1)
      setPlaying(true)
    },
  }
}

const unitOf = (mode: ColorMode) => colorModes.find((m) => m.id === mode)!

/** The sidebar section under the slice summary: color mode, legend and time by feature. */
export function PreviewInsights({
  thumbnails,
  setThumbnails,
  ...props
}: Parameters<typeof FeatureBreakdown>[0] & {
  insights: Insights
  /** G-code thumbnail sizes, absent for results without a G-code download. */
  thumbnails?: string
  setThumbnails: (value: string) => void
}) {
  return (
    <div className="preview-insights">
      <ColorLegend insights={props.insights} result={props.result} />
      <FeatureBreakdown {...props} />
      {thumbnails !== undefined && (
        <div className="thumbnail-setting">
          <h3>G-code file</h3>
          <Row label="Thumbnails" icon={Image}>
            <div className="select">
              <span>{sizeLabel(thumbnails)}</span>
              <ChevronDown />
              <select
                aria-label="Thumbnails"
                value={thumbnails}
                onChange={(e) => setThumbnails(e.target.value)}
              >
                {[...new Set([thumbnails, ...thumbnailChoices])].map((value) => (
                  <option key={value} value={value}>
                    {sizeLabel(value)}
                  </option>
                ))}
              </select>
            </div>
          </Row>
          <p>
            A picture of this plate in the file header for printer screens, Mainsail, Fluidd and OctoPrint.
            The small one is for file lists. Expect 20 to 100 KB more per file.
          </p>
        </div>
      )}
    </div>
  )
}

function ColorLegend({ insights, result }: { insights: Insights; result: SliceResult }) {
  const { mode, setMode, reason, active, range } = insights
  const info = unitOf(active)
  return (
    <div className="color-legend">
      <h3>Toolpaths</h3>
      <Row label="Color by" icon={Palette}>
        <div className="select">
          <span>{unitOf(mode).label}</span>
          <ChevronDown />
          <select aria-label="Color By" value={mode} onChange={(e) => setMode(e.target.value as ColorMode)}>
            {colorModes.map((m) => (
              <option key={m.id} value={m.id} disabled={!!unavailable(result, m.id)}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </Row>
      {reason && <p className="caution">{reason}</p>}
      {active !== 'feature' &&
        (range ? (
          <div className="ramp" data-mode={active}>
            <i style={{ background: `linear-gradient(90deg, ${ramp.join(', ')})` }} />
            <span>
              <strong data-legend="min">{fmt(range.min, info.digits)}</strong>
              <small>{info.unit}</small>
              <strong data-legend="max">{fmt(range.max, info.digits)}</strong>
            </span>
            <p>
              {active === 'layerTime'
                ? 'Each layer in one color. '
                : 'Over the features shown, across all layers. '}
              Travel stays grey.
            </p>
          </div>
        ) : (
          <p className="caution">
            Show at least one extruded feature to color by {info.label.toLowerCase()}.
          </p>
        ))}
    </div>
  )
}

/** Time and filament per feature. The switch shows or hides a feature, its name shows only it. */
function FeatureBreakdown({
  result,
  paths,
  setPaths,
  gramsPerMm,
  imported,
}: {
  result: SliceResult
  paths: boolean[]
  setPaths: (paths: boolean[]) => void
  gramsPerMm: number
  imported?: boolean
}) {
  const data = useMemo(() => breakdown(result, gramsPerMm), [result, gramsPerMm])
  const only = (slot: number) =>
    paths.every((on, i) => !pathColors[i] || !featureNames[i] || on === (i === slot))
  const difference = data.seconds - result.seconds
  return (
    <div className="breakdown">
      <h3>Time by feature</h3>
      <table>
        <thead>
          <tr>
            <th>Feature</th>
            <th>Time</th>
            <th>Share</th>
            <th>{gramsPerMm ? 'Filament' : 'Length'}</th>
            <th aria-label="Shown" />
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => {
            const toggle = row.slot < pathColors.length
            return (
              <tr
                key={row.slot}
                data-feature={row.name}
                data-seconds={row.seconds}
                className={toggle && !paths[row.slot] ? 'off' : ''}
              >
                <td>
                  {toggle ? (
                    <button
                      title={only(row.slot) ? 'Show All Features' : 'Show Only ' + row.name}
                      onClick={() => setPaths(paths.map((_, i) => (only(row.slot) ? true : i === row.slot)))}
                    >
                      <i style={{ background: pathColors[row.slot] }} />
                      {row.name}
                    </button>
                  ) : (
                    <span title="Retraction, Z hops and layer changes. No path is drawn for them.">
                      <i />
                      {row.name}
                    </span>
                  )}
                </td>
                <td>{data.timed ? fmtSeconds(row.seconds) : '—'}</td>
                <td>{data.timed && data.seconds ? share(row.seconds / data.seconds) : '—'}</td>
                <td>
                  {row.slot === 0 || !gramsPerMm
                    ? fmt(row.meters, row.meters < 10 ? 1 : 0) + ' m'
                    : fmt(row.grams, row.grams < 10 ? 1 : 0) + ' g'}
                </td>
                <td>
                  {toggle && (
                    <Switch
                      label={row.name}
                      value={paths[row.slot]}
                      onChange={(v) => setPaths(paths.map((o, k) => (k === row.slot ? v : o)))}
                    />
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr>
            <th>Total</th>
            <th data-total-seconds={Math.round(data.seconds)}>
              {data.timed ? fmtSeconds(data.seconds) : '—'}
            </th>
            <th />
            <th>{gramsPerMm ? fmt(data.grams, 1) + ' g' : ''}</th>
            <th />
          </tr>
        </tfoot>
      </table>
      <p>
        {imported
          ? 'Times come from Zplane’s motion model using the file’s feed rates and acceleration limits.' +
            (Math.abs(difference) >= 60
              ? ` The file’s own estimate is ${duration(result.seconds)} and may include heating or a different model.`
              : '')
          : desktop && !result.modelSeconds
            ? 'Times are OrcaSlicer’s own estimates for each layer and kind of line.'
            : `Times come from Zplane’s motion model of the G-code, ${
                result.modelSeconds
                  ? `scaled ${result.seconds < result.modelSeconds ? 'down' : 'up'} ${fmt(Math.abs(result.seconds / result.modelSeconds - 1) * 100, 1)}% `
                  : ''
              }to match the slicer’s estimate. Heating and homing are not included.`}
      </p>
    </div>
  )
}

/** Time per layer above the layer slider. Click or drag to jump to a layer. */
export function LayerChart({
  result,
  layer,
  setLayer,
  minimum,
}: {
  result: SliceResult
  layer: number
  setLayer: (layer: number) => void
  minimum?: number
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [hover, setHover] = useState<number>()
  const times = result.layers.map((l) => l.seconds ?? 0)
  const peak = Math.max(...times, minimum ?? 0, 0.001)
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const css = getComputedStyle(c)
    const ratio = Math.min(devicePixelRatio, 2)
    const w = Math.round(c.clientWidth * ratio),
      h = Math.round(c.clientHeight * ratio)
    if (!w || !h) return
    c.width = w
    c.height = h
    const g = c.getContext('2d')!
    g.clearRect(0, 0, w, h)
    const n = times.length
    const bar = css.getPropertyValue('--chart-bar'),
      short = css.getPropertyValue('--chart-short'),
      mark = css.getPropertyValue('--chart-mark')
    // One column per pixel at most, showing the slowest layer it covers.
    const columns = Math.min(n, w)
    for (let col = 0; col < columns; col++) {
      const from = Math.floor((col * n) / columns),
        to = Math.max(from + 1, Math.floor(((col + 1) * n) / columns))
      let t = 0
      for (let i = from; i < to; i++) t = Math.max(t, times[i])
      const x0 = Math.floor((col * w) / columns),
        x1 = Math.max(x0 + 1, Math.floor(((col + 1) * w) / columns) - (columns < w / 3 ? ratio : 0))
      const y = h - (t / peak) * (h - 2 * ratio)
      g.fillStyle = minimum && t < minimum ? short : bar
      g.fillRect(x0, y, x1 - x0, h - y)
    }
    if (minimum) {
      const y = Math.round(h - (minimum / peak) * (h - 2 * ratio)) + 0.5
      g.strokeStyle = short
      g.setLineDash([3 * ratio, 3 * ratio])
      g.lineWidth = ratio
      g.beginPath()
      g.moveTo(0, y)
      g.lineTo(w, y)
      g.stroke()
      g.setLineDash([])
    }
    const x = ((layer - 0.5) / n) * w
    g.fillStyle = mark
    g.fillRect(Math.round(x - ratio), 0, 2 * ratio, h)
  })
  const at = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.min(times.length, Math.max(1, Math.ceil(((e.clientX - r.left) / r.width) * times.length)))
  }
  const shown = hover ?? layer
  const below = minimum ? times.filter((t) => t < minimum).length : 0
  return (
    <div className="layer-chart">
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Layer times, ${duration(Math.min(...times))} to ${duration(peak)}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          setLayer(at(e))
        }}
        onPointerMove={(e) => {
          setHover(at(e))
          if (e.buttons) setLayer(at(e))
        }}
        onPointerLeave={() => setHover(undefined)}
      />
      <span className="chart-readout">
        <span>
          Layer {shown} · <strong>{fmtSeconds(times[shown - 1])}</strong>
        </span>
        {minimum ? (
          <small title="The dashed line is the minimum layer time. Layers below it in the warning color print faster than it, even after the cooling slowdown.">
            {below ? `${below} under ${fmtSeconds(minimum)}` : `Min ${fmtSeconds(minimum)}`}
          </small>
        ) : null}
      </span>
    </div>
  )
}

const fmtSeconds = (t = 0) => (t < 60 ? fmt(t, t < 10 ? 1 : 0) + ' s' : duration(t))
const share = (f: number) => (f > 0 && f < 0.01 ? '<1%' : Math.round(f * 100) + '%')

/** Step through the current layer move by move. */
export function MoveScrubber({
  insights,
  result,
  layer,
}: {
  insights: Insights
  result: SliceResult
  layer: number
}) {
  const { moves, count, seek, step, playing, play } = insights
  const current = result.layers[layer - 1]
  if (!current || !count) return null
  const index = (moves ?? count) - 1
  const s = current.segments,
    role = s[index * 5 + 4]
  const length = Math.hypot(s[index * 5 + 2] - s[index * 5], s[index * 5 + 3] - s[index * 5 + 1])
  const speed = moveValue(current, index, 'speed'),
    flow = moveValue(current, index, 'flow')
  return (
    <div className="move-scrubber">
      <IconButton label="Previous Move" icon={SkipBack} side="top" onClick={() => step(-1)} shortcut="←" />
      <IconButton
        label={playing ? 'Pause Moves' : 'Play Moves'}
        icon={playing ? Pause : Play}
        side="top"
        onClick={play}
      />
      <input
        type="range"
        aria-label="Move"
        min={1}
        max={count}
        value={moves ?? count}
        onChange={(e) => seek(+e.target.value)}
      />
      <IconButton label="Next Move" icon={SkipForward} side="top" onClick={() => step(1)} shortcut="→" />
      <p className="move-readout" aria-live="polite">
        <span>
          Move {(index + 1).toLocaleString()} <small>/ {count.toLocaleString()}</small>
        </span>
        <span>
          <i style={{ background: pathColors[role] }} />
          {featureNames[role]}
        </span>
        <span>{speed > 0 ? fmt(speed, 0) + ' mm/s' : '— mm/s'}</span>
        {role > 0 && (
          <span>{current.widths[index] > 0 ? fmt(current.widths[index], 2) + ' mm wide' : ''}</span>
        )}
        <span>{fmt(length, length < 10 ? 2 : 1)} mm long</span>
        {role > 0 && flow > 0 && <span>{fmt(flow, 1)} mm³/s</span>}
      </p>
    </div>
  )
}
