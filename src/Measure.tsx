import { useState } from 'react'
import { Ruler, RotateCcw, X } from 'lucide-react'
import { IconButton, Switch } from './controls'
import type { MeasurementPoint } from './scene'

export function Measure({
  points,
  close,
  reset,
  snap,
}: {
  points: MeasurementPoint[]
  close: () => void
  reset: () => void
  snap: (value: boolean) => void
}) {
  const [enabled, setEnabled] = useState(false)
  const [a, b] = points
  const delta = b ? b.position.map((n, i) => Math.abs(n - a.position[i])) : []
  const distance = Math.hypot(...delta).toFixed(2)
  return (
    <>
      <svg className="ruler-overlay" aria-hidden>
        {b && (
          <>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={4} stroke="#11182c88" />
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={2} stroke="white" strokeDasharray="6 3" />
            <g transform={`translate(${(a.x + b.x) / 2} ${(a.y + b.y) / 2 - 25})`}>
              <rect x="-49" y="-14" width="98" height="28" rx="7" fill="var(--tooltip)" />
              <text textAnchor="middle" y="5" fill="var(--tip-text)" fontSize={13} fontWeight={550}>
                {distance} mm
              </text>
            </g>
          </>
        )}
        {points.map(({ x, y }, i) => (
          <g key={i}>
            <circle cx={x} cy={y} r={6} fill="var(--action)" stroke="#fff" strokeWidth={2} />
            <circle cx={x} cy={y} r={1.8} fill="var(--on-action)" />
          </g>
        ))}
      </svg>
      <section className="floating measure-panel pop" aria-label="Surface measurement">
        <header>
          <Ruler />
          <strong>Measure</strong>
          <IconButton label="Reset Measurement" icon={RotateCcw} disabled={!a} onClick={reset} />
          <IconButton label="Close Measurement" icon={X} onClick={close} />
        </header>
        <div aria-live="polite">
          {b ? (
            <>
              <strong>{distance} mm</strong>
              <div className="ruler-axes">
                {delta.map((v, i) => (
                  <span key={i}>
                    {'XYZ'[i]} {v.toFixed(2)}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p>
              {a ? 'Pick the second point. Drag to orbit.' : 'Pick two points on any model. Drag to orbit.'}
            </p>
          )}
        </div>
        <label>
          Snap to vertices{' '}
          <Switch
            label="Snap to vertices"
            value={enabled}
            onChange={(value) => {
              setEnabled(value)
              snap(value)
            }}
          />
        </label>
      </section>
    </>
  )
}
