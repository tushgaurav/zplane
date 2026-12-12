import { useState } from 'react'
import {
  ChevronDown,
  Check,
  Grid2X2,
  Layers2,
  Layers,
  GalleryVerticalEnd,
  Shield,
  Box,
  Boxes,
  Gauge,
  Scan,
  Thermometer,
  Cylinder,
  Fan,
  Clock3,
  Coins,
  ArrowLeftRight,
  ChartNoAxesColumn,
  type LucideIcon,
} from 'lucide-react'
import { Dialog, LayersArt, Num, PrinterArt, Row, Select, Spool, Switch } from './controls'
import { colors, materials, presets, printers, duration, fmt, type Project, type XYZ } from './project'
import type { Settings, SliceResult } from './engine'
import { pathColors } from './geometry/toolpaths'

export function applyPreset(s: Settings, i: number): Settings {
  const { factor, walls, infill, speed } = presets[i]
  return {
    ...s,
    layerHeight: +(s.nozzle * factor).toFixed(2),
    speed: s.material === 'TPU' ? Math.min(speed, 25) : speed,
    walls,
    infill,
  }
}
export function Inspector({
  project: p,
  change,
  compare,
}: {
  project: Project
  change: (p: Partial<Project>) => void
  compare: () => void
}) {
  const [advanced, setAdvanced] = useState(false)
  const [modal, setModal] = useState('')
  const s = p.settings
  const update = (o: Partial<Settings>) => change({ settings: { ...s, ...o } })
  const num = (
    key: keyof Settings,
    label: string,
    icon: LucideIcon,
    min: number,
    max: number,
    unit = '',
    step = 1,
    decimals = 0,
    buttons = false,
  ) => (
    <Row key={key} label={label} icon={icon}>
      <Num
        {...{ label, min, max, unit, step, decimals, buttons }}
        value={Number(s[key] ?? 0)}
        onChange={(n) => update({ [key]: n })}
      />
    </Row>
  )
  const toggle = (key: keyof Settings, label: string, icon: LucideIcon) => (
    <Row label={label} icon={icon}>
      <Switch label={label} value={!!s[key]} onChange={(n) => update({ [key]: n })} />
    </Row>
  )
  return (
    <>
      <div className="equipment">
        <h3>Printer</h3>
        <button className="equipment-btn" onClick={() => setModal('Printer')}>
          <PrinterArt />
          <span>
            <strong>{s.printer}</strong>
            <small>
              {s.nozzle} mm Nozzle <b>·</b> {s.bed.join(' × ')} mm
            </small>
          </span>
          <ChevronDown />
        </button>
        <h3>Filament</h3>
        <button className="equipment-btn" onClick={() => setModal('Filament')}>
          <Spool color={p.color} />
          <span>
            <strong>Generic {s.material}</strong>
            <small>
              1.75 mm <b>·</b> {s.nozzleTemp} °C
            </small>
          </span>
          <span className="swatch" style={{ background: p.color }} />
          <ChevronDown />
        </button>
      </div>
      <section className="process">
        <div className="spread">
          <h3>Print settings</h3>
          <label className="toggle-label">
            Advanced
            <Switch label="Advanced" value={advanced} onChange={setAdvanced} />
          </label>
        </div>
        <div className="presets">
          {presets.map((pre, i) => {
            const { layerHeight } = applyPreset(s, i)
            const preset = applyPreset(s, i)
            const match = (['layerHeight', 'speed', 'walls', 'infill'] as const).every(
              (k) => preset[k] === s[k],
            )
            return (
              <button
                className="preset"
                aria-pressed={match}
                key={pre.name}
                onClick={() => update(applyPreset(s, i))}
              >
                <LayersArt level={i} />
                <strong>{pre.name}</strong>
                <small>{layerHeight.toFixed(2)} mm</small>
              </button>
            )
          })}
        </div>
        <div className="settings-list">
          {num('layerHeight', 'Layer height', Layers2, 0.04, +(0.8 * s.nozzle).toFixed(3), 'mm', 0.01, 2)}
          {num('walls', 'Wall loops', Box, 1, 20, '', 1, 0, true)}
          {num('infill', 'Infill density', Boxes, 0, 100, '%')}
          <Row label="Infill pattern" icon={Grid2X2}>
            <Select
              label="Infill pattern"
              value={s.pattern[0].toUpperCase() + s.pattern.slice(1)}
              options={['Grid', 'Gyroid', 'Cubic', 'Rectilinear', 'Honeycomb', 'Triangles']}
              onChange={(v) => update({ pattern: v.toLowerCase() as Settings['pattern'] })}
            />
          </Row>
          {advanced && (
            <>
              {num('topLayers', 'Top layers', GalleryVerticalEnd, 0, 50, '', 1, 0, true)}
              {num('bottomLayers', 'Bottom layers', Layers, 0, 50, '', 1, 0, true)}
              {toggle('ironing', 'Ironing', Layers2)}
              <h4>Speed & cooling</h4>
              {num('speed', 'Print speed', Gauge, 1, 600, 'mm/s')}
              {num('travelSpeed', 'Travel speed', Gauge, 1, 800, 'mm/s')}
              {num('fan', 'Fan speed', Fan, 0, 100, '%')}
              {num('retraction', 'Retraction', ArrowLeftRight, 0, 15, 'mm', 0.1, 1)}
              <h4>Support & adhesion</h4>
            </>
          )}
          {toggle('supports', 'Supports', Shield)}
          {s.supports && (
            <>
              <Row label="Support style" icon={ChartNoAxesColumn}>
                <Select
                  label="Support style"
                  value={s.supportStyle === 'tree' ? 'Tree' : 'Grid'}
                  options={['Grid', 'Tree']}
                  onChange={(v) => update({ supportStyle: v === 'Tree' ? 'tree' : 'grid' })}
                />
              </Row>
              {num('supportAngle', 'Support angle', Scan, 0, 90, '°')}
            </>
          )}
          {toggle('brim', 'Brim', Scan)}
          {s.brim && num('brimWidth', 'Brim width', Scan, 1, 40, 'mm')}
          {advanced && toggle('skirt', 'Skirt', Scan)}
        </div>
        <button className="compare-link" onClick={compare}>
          <ChartNoAxesColumn />
          Compare Presets
        </button>
      </section>
      {modal && (
        <Dialog key={modal} title={modal} close={() => setModal('')}>
          {modal === 'Printer' ? (
            <PrinterDialog
              settings={s}
              done={(a) => {
                update(a)
                setModal('')
              }}
            />
          ) : (
            <FilamentDialog
              p={p}
              done={(a) => {
                change(a)
                setModal('')
              }}
            />
          )}
        </Dialog>
      )}
    </>
  )
}
function PrinterDialog({ settings: s, done }: { settings: Settings; done: (s: Partial<Settings>) => void }) {
  const [printer, setPrinter] = useState(s.printer!),
    [nozzle, setNozzle] = useState(s.nozzle),
    [bed, setBed] = useState(s.bed)
  return (
    <>
      <div className="choice-list">
        {printers.map((pr) => (
          <button
            key={pr.name}
            aria-pressed={pr.name === printer}
            onClick={() => {
              setPrinter(pr.name)
              if (pr.name !== 'Custom Marlin') setBed(pr.bed)
            }}
          >
            <strong>{pr.name}</strong>
            <small>{pr.name !== 'Custom Marlin' ? pr.bed.join(' × ') + ' mm' : 'Custom Bed'}</small>
            {pr.name === printer && <Check />}
          </button>
        ))}
      </div>
      {printer === 'Custom Marlin' &&
        bed.map((n, i) => (
          <Row key={i} label={['Width (X)', 'Depth (Y)', 'Height (Z)'][i]}>
            <Num
              label={'Bed ' + 'XYZ'[i]}
              unit="mm"
              value={n}
              min={10}
              max={2000}
              onChange={(n) => {
                const a = [...bed] as XYZ
                a[i] = n
                setBed(a)
              }}
            />
          </Row>
        ))}
      <Row label="Nozzle diameter">
        <Select
          label="Nozzle diameter"
          options={['0.2', '0.25', '0.3', '0.4', '0.5', '0.6', '0.8', '1'].map((x) => x + ' mm')}
          value={nozzle + ' mm'}
          onChange={(v) => setNozzle(parseFloat(v))}
        />
      </Row>
      <p>
        Single extruder, 1.75 mm filament, front-left origin. Zplane generates generic Marlin G-code. Verify
        your machine’s limits and start sequence before printing.
      </p>
      <button
        className="primary"
        onClick={() =>
          done({
            printer,
            nozzle,
            bed,
            layerHeight: nozzle === s.nozzle ? s.layerHeight : +(nozzle * 0.5).toFixed(2),
          })
        }
      >
        Apply Printer
      </button>
    </>
  )
}
function FilamentDialog({ p, done }: { p: Project; done: (p: Partial<Project>) => void }) {
  const [s, set] = useState(p.settings),
    [color, setColor] = useState(p.color),
    [price, setPrice] = useState(p.price)
  return (
    <>
      <div className="material-choices">
        {materials.map((m) => (
          <button
            key={m.name}
            aria-pressed={m.name === s.material}
            onClick={() => {
              set({
                ...s,
                material: m.name,
                nozzleTemp: m.nozzleTemp,
                bedTemp: m.bedTemp,
                fan: m.fan,
                speed: m.name === 'TPU' ? 25 : s.material === 'TPU' ? 50 : s.speed,
              })
              setPrice(m.price)
            }}
          >
            {m.name}
          </button>
        ))}
      </div>
      <h4>Filament color</h4>
      <div className="palette">
        {colors.map((c) => (
          <button
            key={c}
            aria-label={'Choose ' + c}
            className="swatch"
            style={{ background: c }}
            aria-pressed={c === color}
            onClick={() => setColor(c)}
          >
            {c === color && <Check />}
          </button>
        ))}
        <label className="custom-color">
          <input
            aria-label="Custom color"
            type="color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
          />
        </label>
      </div>
      <Row label="Nozzle temperature" icon={Thermometer}>
        <Num
          label="Nozzle temperature"
          value={s.nozzleTemp}
          min={150}
          max={300}
          unit="°C"
          onChange={(nozzleTemp) => set({ ...s, nozzleTemp })}
        />
      </Row>
      <Row label="Bed temperature" icon={Thermometer}>
        <Num
          label="Bed temperature"
          value={s.bedTemp}
          max={120}
          unit="°C"
          onChange={(bedTemp) => set({ ...s, bedTemp })}
        />
      </Row>
      <Row label="Cost per kilogram" icon={Coins}>
        <Num
          label="Cost per kilogram"
          value={price}
          unit="USD"
          decimals={2}
          step={0.5}
          max={10000}
          onChange={setPrice}
        />
      </Row>
      <p>Check temperatures against the filament label and your printer’s hot end and bed limits.</p>
      <button className="primary" onClick={() => done({ color, price, settings: s })}>
        Apply Filament
      </button>
    </>
  )
}

export function PreviewInfo({
  result: r,
  p,
  paths,
  setPaths,
  compare,
}: {
  result: SliceResult
  p: Project
  paths: boolean[]
  setPaths: (a: boolean[]) => void
  compare: () => void
}) {
  const s = p.settings
  return (
    <div className="preview-info">
      <h3>Slice summary</h3>
      <div className="summary">
        <div>
          <Clock3 />
          Print time<strong>{duration(r.seconds)}</strong>
        </div>
        <div>
          <Cylinder />
          Filament<strong>{fmt(r.grams)} g</strong>
        </div>
        <div>
          <Coins />
          Cost<strong>${((p.price * r.grams) / 1000).toFixed(2)}</strong>
        </div>
      </div>
      <Row label="Printer">
        <strong>{s.printer}</strong>
      </Row>
      <Row label={'Generic ' + s.material}>
        <strong>{fmt(r.meters, 2)} m</strong>
      </Row>
      <Row label="Layers">
        <strong>
          {r.layers.length} × {s.layerHeight} mm
        </strong>
      </Row>
      <button className="secondary full" onClick={compare}>
        <ChartNoAxesColumn />
        Compare Presets
      </button>
      <h3>Toolpaths</h3>
      {['Travel', 'Walls', '', 'Sparse Infill', 'Solid Infill', 'Supports', 'Skirt & Brim'].map(
        (label, i) =>
          label && (
            <Row key={i} label={label}>
              <div className="path-toggle">
                <i style={{ background: pathColors[i] }} />
                <Switch
                  label={label}
                  value={paths[i]}
                  onChange={(v) => setPaths(paths.map((o, k) => (k === i ? v : o)))}
                />
              </div>
            </Row>
          ),
      )}
      {r.warnings.map((w, i) => (
        <p key={i}>{w}</p>
      ))}
    </div>
  )
}
