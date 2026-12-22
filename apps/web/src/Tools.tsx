import { useState, useEffect } from 'react'
import {
  X,
  Lock,
  Unlock,
  RotateCcw,
  Check,
  LoaderCircle,
  ArrowDownToLine,
  MousePointer2,
  Move,
  Rotate3D,
  Scaling,
  type LucideIcon,
} from 'lucide-react'
import { Dialog, IconButton, Row, Num, Switch } from './controls'
import { duration, fmt, placement, presets, triangles, type Project, type Part, type XYZ } from './project'
import { applyPreset } from './Inspector'
import { totalCost } from './pricing'
import { slice, type Settings } from './engine'
import type { Tool } from './scene'
export const tools: [Tool, string, LucideIcon, string][] = [
  ['select', 'Select', MousePointer2, 'V'],
  ['move', 'Move', Move, 'M'],
  ['rotate', 'Rotate', Rotate3D, 'R'],
  ['scale', 'Scale', Scaling, 'S'],
]
export function Transform({
  part,
  tool,
  change,
  close,
  bed,
  layFlat,
}: {
  layFlat: () => void
  part: Part
  tool: Tool
  change: (p: Partial<Part>) => void
  close: () => void
  bed: XYZ
}) {
  const [uniform, setUniform] = useState(true)
  if (tool === 'face')
    return (
      <section className="floating transform pop">
        <header>
          <h3>Lay on Face</h3>
          <IconButton label="Cancel" icon={X} onClick={close} />
        </header>
        <p>Click the flat surface you want facing down. Drag the view to find it.</p>
      </section>
    )
  const { size } = placement(part)
  const reset = () =>
    change(
      tool === 'scale' ? { scale: [1, 1, 1] } : tool === 'move' ? { x: 0, y: 0 } : { rotation: [0, 0, 0] },
    )
  return (
    <section className="floating transform pop">
      <header>
        <h3>{tools.find((t) => t[0] === tool)?.[1]}</h3>
        <IconButton label="Reset" icon={RotateCcw} onClick={reset} />
        <IconButton label="Done" icon={X} onClick={close} />
      </header>
      {tool === 'scale' && (
        <Row label="Uniform Scale" icon={uniform ? Lock : Unlock}>
          <Switch label="Uniform Scale" value={uniform} onChange={setUniform} />
        </Row>
      )}
      {['X', 'Y', 'Z'].map((axis, i) => {
        const move = tool === 'move',
          rotate = tool === 'rotate'
        if (move && i === 2) return null
        const unit = move ? 'mm' : rotate ? '°' : '%'
        const value = move
          ? (i ? part.y : part.x) + bed[i] / 2
          : rotate
            ? part.rotation[i]
            : part.scale[i] * 100
        return (
          <Row key={axis} label={axis}>
            <Num
              value={value}
              label={axis + ' ' + tool}
              unit={unit}
              min={move ? -2000 : rotate ? -360 : 0.01}
              max={move ? 4000 : rotate ? 360 : 10000}
              decimals={move ? 2 : rotate ? 1 : 2}
              onChange={(n) => {
                if (move) change({ [i ? 'y' : 'x']: n - bed[i] / 2 })
                else if (rotate) {
                  const r = [...part.rotation] as XYZ
                  r[i] = n
                  change({ rotation: r })
                } else {
                  const s = [...part.scale] as XYZ
                  s[i] = n / 100
                  change({ scale: uniform ? [n / 100, n / 100, n / 100] : s })
                }
              }}
            />
            {rotate && (
              <button
                className="quarter"
                aria-label={'Rotate ' + axis + ' 90 Degrees'}
                onClick={() => {
                  const r = [...part.rotation] as XYZ
                  r[i] = (r[i] + 90) % 360
                  change({ rotation: r })
                }}
              >
                +90°
              </button>
            )}
          </Row>
        )
      })}
      <small className="hint">
        {tool === 'rotate'
          ? 'Drag horizontally to spin around Z.'
          : tool === 'scale'
            ? 'Drag vertically to resize.'
            : 'Drag the object across the plate.'}
      </small>
      <small>{size.map((n) => fmt(n)).join(' × ')} mm</small>
      {tool === 'move' ? (
        <button className="secondary full" onClick={reset}>
          Center on Bed
        </button>
      ) : tool === 'scale' ? (
        <button
          className="secondary full"
          onClick={() => {
            const factor = Math.min(...size.map((n, i) => (bed[i] - (i === 2 ? 1 : 14)) / n))
            if (factor > 0) change({ x: 0, y: 0, scale: part.scale.map((n) => n * factor) as XYZ })
          }}
        >
          Fit to Bed
        </button>
      ) : (
        <button className="secondary full" onClick={layFlat}>
          <ArrowDownToLine />
          Lay on Face
        </button>
      )}
    </section>
  )
}
type Stats = { seconds: number; grams: number }
export function Compare({
  project: p,
  close,
  choose,
}: {
  project: Project
  close: () => void
  choose: (s: Settings) => void
}) {
  const [results, setResults] = useState<Stats[]>([]),
    [error, setError] = useState(''),
    [progress, setProgress] = useState(0)
  const [hours, setHours] = useState(0),
    [grams, setGrams] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const run = async () => {
      const mesh = triangles(p.parts, p.settings.bed)
      for (let i = 0; i < presets.length; i++) {
        setProgress(0)
        const { seconds, grams } = await slice(
          mesh,
          applyPreset(p.settings, i),
          setProgress,
          controller.signal,
          true,
        )
        setResults((a) => [...a, { seconds, grams }])
      }
    }
    run().catch((e) => {
      if (!controller.signal.aborted) setError(e.message)
    })
    return () => controller.abort()
  }, [p])
  const matches = results.map((r) => (!hours || r.seconds <= hours * 3600) && (!grams || r.grams <= grams))
  const best = matches.lastIndexOf(true)
  const done = results.length === presets.length
  return (
    <Dialog title="Compare Presets" close={close} wide>
      <p>
        Set a time or material limit to find the finest preset that fits. Leave a limit at zero to skip it.
      </p>
      <div className="goals">
        <Row label="Time limit">
          <Num label="Time limit" value={hours} decimals={1} step={0.5} unit="h" onChange={setHours} />
        </Row>
        <Row label="Filament limit">
          <Num label="Filament limit" value={grams} max={50000} unit="g" onChange={setGrams} />
        </Row>
      </div>
      <div className="results">
        {presets.map(({ name }, i) => {
          const r = results[i],
            s = applyPreset(p.settings, i)
          return (
            <button
              className={done && best === i && (grams || hours) ? 'best' : ''}
              key={name}
              disabled={!r}
              onClick={() => choose(s)}
            >
              <strong>
                {name}
                <small>{s.layerHeight.toFixed(2)} mm</small>
              </strong>
              {r ? (
                <>
                  <div className="stat">
                    {duration(r.seconds)}
                    <div className="bar">
                      <i
                        style={{
                          width: (100 * r.seconds) / Math.max(...results.map((v) => v.seconds)) + '%',
                        }}
                      />
                    </div>
                  </div>
                  <span>{fmt(r.grams)} g</span>
                  <span>{totalCost(p, r)}</span>
                  {(hours || grams) > 0 && !matches[i] ? <X /> : <Check />}
                </>
              ) : !error && i === results.length ? (
                <span className="working">
                  <LoaderCircle />
                  {Math.round(progress * 100)}%
                </span>
              ) : (
                <small>—</small>
              )}
            </button>
          )
        })}
      </div>
      <p>
        {error ||
          (done && (hours || grams)
            ? best === -1
              ? 'No preset fits these limits. Try a smaller scale or adjust the limits.'
              : presets[best].name + ' is the finest preset within your limits.'
            : 'Select a row to apply its layer height, wall count, infill and speed. Estimates exclude printer warm-up.')}
      </p>
    </Dialog>
  )
}
