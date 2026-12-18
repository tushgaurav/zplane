import { useId } from 'react'
import { Coins, Info } from 'lucide-react'
import { breakdown, money } from './pricing'
import { duration, fmt, type Project } from './project'

/** The Cost tile of the slice summary. Hovering it, or focusing its info button, shows the breakdown. */
export function CostTile({ p, r }: { p: Project; r: { seconds: number; grams: number } }) {
  const id = useId()
  const b = breakdown(p, r)
  const m = (n: number) => money(b.region, n)
  return (
    <div className="cost-tile">
      <Coins />
      <span className="cost-label">
        Cost
        <button className="cost-info" aria-label="Cost Breakdown" aria-describedby={id}>
          <Info />
        </button>
      </span>
      <strong>{m(b.total)}</strong>
      <div className="cost-breakdown" role="tooltip" id={id}>
        <h4>Cost Breakdown</h4>
        <dl>
          <div>
            <dt>
              Filament
              <small>
                {fmt(r.grams)} g at {money(b.region, b.price, b.price >= 100 ? 0 : 2)}/kg
              </small>
            </dt>
            <dd>{m(b.filament)}</dd>
          </div>
          <div>
            <dt>
              Electricity
              <small>
                {fmt(b.kWh, 2)} kWh at {m(b.electricity)}/kWh
              </small>
              <small>
                {b.watts} W{b.auto ? ' estimated' : ''} for {duration(r.seconds)}
              </small>
            </dt>
            <dd>{m(b.power)}</dd>
          </div>
          <div className="cost-total">
            <dt>Total</dt>
            <dd>{m(b.total)}</dd>
          </div>
        </dl>
        <p>Rough estimate for {b.region.name}. Change the region and rates in Filament.</p>
      </div>
    </div>
  )
}
