import { useEffect, useRef, useState } from 'react'
import { FlaskConical, LoaderCircle } from 'lucide-react'
import { Dialog, Num, Row } from './controls'
import type { Settings } from './engine'
import { advanceAt, flavorOf, type LayerAction } from './engine/layerActions'
import {
  advanceActions,
  stepHeight,
  towerActions,
  towerHeight,
  towerSteps,
  type CalibrationRequest,
  type CalibrationResponse,
} from './geometry/calibration'
import { prepareMesh } from './io/mesh'
import { actionsBlocked } from './LayerActions'
import { printerOf } from './printers'
import { newPart, partId, type Part, type Project } from './project'

type Test = 'Temperature Tower' | 'Pressure Advance Tower'
const tests: Test[] = ['Temperature Tower', 'Pressure Advance Tower']
// Hottest first, so the tower starts where the filament bonds best.
const ranges: Record<string, [number, number]> = {
  PLA: [230, 190],
  PETG: [260, 220],
  ABS: [265, 230],
  TPU: [240, 210],
}
// Typical spans: direct drive extruders settle well below 0.1, Bowden tubes need far more.
const advanceSteps = { 'Direct Drive': 0.002, Bowden: 0.02 }
type Extruder = keyof typeof advanceSteps

function build(request: CalibrationRequest) {
  const worker = new Worker(new URL('./geometry/calibration.worker.ts', import.meta.url), { type: 'module' })
  return new Promise<Float32Array>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<CalibrationResponse>) =>
      'error' in data ? reject(new Error(data.error)) : resolve(data.points)
    worker.onerror = () => reject(new Error('Could not build this calibration model.'))
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}

export function Calibration({
  project: p,
  close,
  create,
  apply,
}: {
  project: Project
  close: () => void
  create: (part: Part, actions: LayerAction[]) => void
  apply: (settings: Settings, message: string) => void
}) {
  const s = p.settings
  const printer = printerOf(s)
  const max = printer?.maxNozzle ?? 300
  const [hot, cold] = ranges[s.material] ?? ranges.PLA
  const [test, setTest] = useState<Test>('Temperature Tower')
  const [start, setStart] = useState(Math.min(hot, max))
  const [end, setEnd] = useState(Math.min(cold, max - 5))
  const [step, setStep] = useState(5)
  const [extruder, setExtruder] = useState<Extruder>(
    printer?.brand === 'Creality' && printer.output === 'marlin' ? 'Bowden' : 'Direct Drive',
  )
  const [paStart, setPaStart] = useState(0)
  const [paStep, setPaStep] = useState(advanceSteps[extruder])
  const [height, setHeight] = useState(Math.min(40, s.bed[2] - 5))
  const [best, setBest] = useState<number>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
  const blocked = actionsBlocked(s)
  const klipper = flavorOf(s) === 'klipper'
  let steps: number[] = [],
    problem = ''
  try {
    steps = towerSteps({ start, end, step })
    if (Math.max(...steps) > max) problem = `This printer allows up to ${max} °C.`
    else if (towerHeight(steps.length) > s.bed[2]) problem = 'This tower is taller than the build volume.'
  } catch (e) {
    problem = (e as Error).message
  }
  // Results for a tower already on this plate.
  const temps = (p.actions ?? []).filter((a) => a.kind === 'temperature').map((a) => a.value!)
  const ramp = p.actions?.find((a) => a.kind === 'advance')
  async function run() {
    setWorking(true)
    setError('')
    try {
      if (test === 'Temperature Tower') {
        const points = await build({ kind: 'temperature', start, end, step })
        if (!alive.current) return
        create(
          newPart(`Temperature Tower ${start}–${end} °C`, prepareMesh(points)),
          towerActions(steps, partId),
        )
      } else {
        const request = { kind: 'advance', start: paStart, step: paStep, height } as const
        const points = await build(request)
        if (!alive.current) return
        create(newPart('Pressure Advance Tower', prepareMesh(points)), advanceActions(request, partId))
      }
    } catch (e) {
      if (alive.current) setError((e as Error).message)
    } finally {
      if (alive.current) setWorking(false)
    }
  }
  return (
    <Dialog title="Calibration" close={close}>
      <div className="edit-panel calibration">
        {blocked ? (
          <p className="caution">
            {blocked} Bambu Studio has its own temperature, flow and pressure advance calibrations in its
            Calibration menu.
          </p>
        ) : (
          <>
            <div role="group" aria-label="Calibration test" className="edit-options">
              {tests.map((t) => (
                <button key={t} aria-pressed={t === test} onClick={() => setTest(t)}>
                  {t}
                </button>
              ))}
            </div>
            {test === 'Temperature Tower' ? (
              <>
                <p>
                  One {stepHeight} mm block per temperature, numbered on the front, with a bridged window for
                  stringing and sag. Zplane sets the nozzle temperature where each block starts.
                </p>
                <Row label="Start temperature">
                  <Num
                    label="Start temperature"
                    value={start}
                    unit="°C"
                    min={150}
                    max={max}
                    step={5}
                    onChange={setStart}
                  />
                </Row>
                <Row label="End temperature">
                  <Num
                    label="End temperature"
                    value={end}
                    unit="°C"
                    min={150}
                    max={max}
                    step={5}
                    onChange={setEnd}
                  />
                </Row>
                <Row label="Step">
                  <Num label="Step" value={step} unit="°C" min={1} max={50} onChange={setStep} />
                </Row>
                <p className={problem ? 'caution' : ''}>
                  {problem ||
                    `${steps.length} blocks, ${towerHeight(steps.length)} mm tall, from ${steps[0]} °C at the bottom to ${steps.at(-1)} °C at the top.`}
                </p>
                <p>
                  <strong>Reading it:</strong> pick the block with the cleanest walls, the least stringing in
                  its window and a bridge that does not sag, and use its number as your nozzle temperature.
                </p>
              </>
            ) : (
              <>
                <p>
                  A hollow {height} mm tube with sharp corners and height marks every 10 mm. Pressure advance
                  rises with every layer using{' '}
                  {klipper ? 'SET_PRESSURE_ADVANCE (Klipper)' : 'M900 K (Marlin linear advance)'}.
                </p>
                <div role="group" aria-label="Extruder" className="edit-options">
                  {(Object.keys(advanceSteps) as Extruder[]).map((e) => (
                    <button
                      key={e}
                      aria-pressed={e === extruder}
                      onClick={() => {
                        setExtruder(e)
                        setPaStep(advanceSteps[e])
                      }}
                    >
                      {e}
                    </button>
                  ))}
                </div>
                <Row label="Start value">
                  <Num
                    label="Start value"
                    value={paStart}
                    min={0}
                    max={1}
                    step={0.005}
                    decimals={3}
                    onChange={setPaStart}
                  />
                </Row>
                <Row label="Rise per mm">
                  <Num
                    label="Rise per mm"
                    value={paStep}
                    min={0.0001}
                    max={0.1}
                    step={0.0005}
                    decimals={4}
                    onChange={setPaStep}
                  />
                </Row>
                <Row label="Tower height">
                  <Num
                    label="Tower height"
                    value={height}
                    unit="mm"
                    min={10}
                    max={Math.min(200, s.bed[2] - 5)}
                    step={5}
                    onChange={setHeight}
                  />
                </Row>
                <p>
                  From {paStart} at the bottom to{' '}
                  {advanceAt({ id: '', z: 0, kind: 'advance', value: paStart, step: paStep }, height)} at the
                  top.{' '}
                  {klipper
                    ? ''
                    : 'Marlin needs LIN_ADVANCE in its firmware; without it the printer ignores M900 and the tower looks the same all the way up.'}
                </p>
                <p>
                  <strong>Reading it:</strong> measure from the bed up to where the corners look best: sharp,
                  with no bulge before a corner and no gap after it. The value is start + height × rise per
                  mm. Enter the height below once the tower is printed.
                </p>
              </>
            )}
            {error && <p className="caution">{error}</p>}
            <button
              className="primary"
              disabled={working || (test === 'Temperature Tower' && !!problem)}
              onClick={run}
            >
              {working ? <LoaderCircle className="spin" /> : <FlaskConical />}
              Create {test}
            </button>
            {test === 'Temperature Tower' && temps.length > 1 && (
              <div className="calibration-result">
                <h4>Result from this plate</h4>
                <div className="calibration-temps">
                  {temps.map((t) => (
                    <button
                      key={t}
                      className="secondary"
                      aria-pressed={s.nozzleTemp === t}
                      disabled={t > max}
                      onClick={() => apply({ ...s, nozzleTemp: t }, `Nozzle temperature is now ${t} °C.`)}
                    >
                      Use {t} °C
                    </button>
                  ))}
                </div>
              </div>
            )}
            {test === 'Pressure Advance Tower' && ramp && (
              <div className="calibration-result">
                <h4>Result from this plate</h4>
                <Row label="Best height">
                  <Num
                    label="Best height"
                    value={best ?? 0}
                    unit="mm"
                    max={200}
                    step={0.5}
                    decimals={1}
                    onChange={setBest}
                  />
                </Row>
                {best !== undefined && (
                  <button
                    className="secondary full"
                    onClick={() => {
                      const value = Math.min(2, advanceAt(ramp, best))
                      apply(
                        { ...s, expert: { ...s.expert, pressureAdvance: value } },
                        `Pressure advance is now ${value}.`,
                      )
                    }}
                  >
                    Use Pressure Advance {Math.min(2, advanceAt(ramp, best))}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}
